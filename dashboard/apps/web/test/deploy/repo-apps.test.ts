/** Which folders of a repository are apps somebody would deploy, and which are not. */

import { describe, expect, it } from "vitest";
import { appsIn } from "@/lib/deploy/repo-apps";

const read = (files: Record<string, string>) => {
    const tree = new Map<string, "blob" | "tree">();
    for (const path of Object.keys(files)) {
        const parts = path.split("/");
        for (let at = 1; at < parts.length; at += 1) tree.set(parts.slice(0, at).join("/"), "tree");
        tree.set(path, "blob");
    }
    return appsIn({ text: async (path) => files[path] }, tree);
};
const manifest = (name: string, more: object = {}) => JSON.stringify({ name, ...more });

describe("the apps of a repository", () => {
    it("finds each one, whatever it is written in, and leaves the shared code out", async () => {
        const apps = await read({
            "package.json": manifest("root", { workspaces: ["apps/*", "packages/*"] }),
            "apps/web/package.json": manifest("@acme/web", {
                dependencies: { next: "15" },
                scripts: { build: "next build", start: "next start" }
            }),
            "apps/api/package.json": manifest("api", { scripts: { start: "node ." } }),
            "apps/worker/Dockerfile": "FROM alpine",
            "services/billing/go.mod": "module billing\n\ngo 1.22\n",
            "services/billing/main.go": "package main",
            "packages/ui/package.json": manifest("ui", { devDependencies: { vite: "6" }, scripts: { build: "vite build" } }),
            "packages/server/package.json": manifest("server", { scripts: { start: "node ." } }),
            "examples/demo/package.json": manifest("demo", { scripts: { start: "node ." } })
        });
        expect(apps.map((app) => [app.directory, app.name, app.builder])).toEqual([
            ["apps/api", "api", "nixpacks"],
            ["apps/web", "web", "nixpacks"],
            ["apps/worker", "worker", "dockerfile"],
            ["packages/server", "server", "nixpacks"],
            ["services/billing", "billing", "nixpacks"]
        ]);
        expect(apps.find((app) => app.name === "web")?.framework).toBe("Next.js");
        expect(apps.find((app) => app.name === "worker")?.framework).toBeNull();
    });

    it("offers nothing for a repository that is one app", async () => {
        expect(await read({ "package.json": manifest("one", { scripts: { start: "x" } }), "src/index.js": "" })).toEqual([]);
        expect(await read({ "web/package.json": manifest("web", { scripts: { start: "x" } }), "lib/a.js": "" })).toEqual([]);
    });

    it("gives two apps of the same name one each", async () => {
        const start = { scripts: { start: "node ." } };
        const apps = await read({
            "shop/server/package.json": manifest("server", start),
            "blog/server/package.json": manifest("Server", start),
            "web/package.json": manifest("web", start)
        });
        expect(apps.map((app) => app.name)).toEqual(["web", "blog-server", "shop-server"]);
    });

    it("survives a manifest that is not one, or that cannot be read", async () => {
        const apps = await read({
            "a/package.json": "{ not json",
            "b/package.json": "[]",
            "c/Dockerfile": "",
            "d/Dockerfile": ""
        });
        expect(apps.map((app) => app.directory)).toEqual(["c", "d"]);
    });
});
