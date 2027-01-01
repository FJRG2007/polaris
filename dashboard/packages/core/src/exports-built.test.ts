import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { exports: Record<string, string | { import?: string }>; scripts: { build: string } };

/** An export whose source the build does not name resolves to a file that is
 *  never written, and every app that imports it stops building. */
describe("the package's exports", () => {
    it("are all written by its build", () => {
        const entries = manifest.scripts.build.split(" ");
        const missing = Object.values(manifest.exports)
            .map((target) => (typeof target === "string" ? target : (target.import ?? "")))
            .filter((file) => /^\.\/dist\/.+\.js$/.test(file))
            .map((file) => file.replace("./dist/", "src/").replace(/\.js$/, ".ts"))
            .filter((source) => !entries.includes(source));
        expect(missing).toEqual([]);
    });
});
