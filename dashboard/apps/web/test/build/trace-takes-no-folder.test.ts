/**
 * No source file makes the build take one of the app's own folders whole.
 *
 * Next lists the files each route needs by reading the code, and a list of words
 * it can work out is read as a list of paths from the app's folder. A command that
 * began with the word `test` put every test file in the list of nearly every route,
 * which is gigabytes of lists, and the build ran out of memory. Run through the
 * tracer the build itself uses, so what counts as a path is its decision.
 */

import path from "node:path";
import ts from "typescript";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const APP = process.cwd();
const ROOT = path.resolve(APP, "../..");

interface Traced {
    fileList: Set<string>;
}
const { nodeFileTrace } = createRequire(import.meta.url)("next/dist/compiled/@vercel/nft") as {
    nodeFileTrace: (files: string[], options: object) => Promise<Traced>;
};

/** The app's own folders, each a word a command could begin with. */
const folders = readdirSync(APP, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-z]/.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== "node_modules");
const names = new RegExp(`["'\`](?:\\./)?(?:${folders.join("|")})["'\`]`);

function sources(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const at = path.join(folder, entry.name);
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(at);
        const source = /\.(ts|tsx|mts)$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name);
        return source ? [at] : [];
    });
}

/** The files in one of those folders that this code would bring along. */
async function takes(file: string, source: string): Promise<string[]> {
    const code = ts.transpileModule(source, {
        fileName: file,
        compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX
        }
    }).outputText;
    const { fileList } = await nodeFileTrace([file], {
        base: ROOT,
        processCwd: APP,
        mixedModules: true,
        ignore: (one: string) => one.includes("node_modules"),
        resolve: async () => [],
        readFile: async (one: string) => (one === file ? code : ""),
        readlink: async () => null
    });
    return [...fileList].filter((one) => one.startsWith(path.join("apps", "web", "test")));
}

describe("what the build lists for each route", () => {
    it("sees a command that begins with a folder's name", async () => {
        const file = path.join(ROOT, "packages/core/src/fixture.ts");
        const command = (argv: string) =>
            `const at = "/fixture/file";\nexport const look = () => {\n    const gz = \`\${at}.gz\`;\n    return ${argv};\n};\n`;
        expect((await takes(file, command('["test", "-f", gz]'))).length).toBeGreaterThan(0);
        expect(await takes(file, command('["sh", "-c", "test -f " + gz]'))).toEqual([]);
    });

    it("holds no test of the app because of any source file", async () => {
        const roots = ["packages", "apps"].flatMap((kind) =>
            readdirSync(path.join(ROOT, kind)).map((name) => path.join(ROOT, kind, name, "src"))
        );
        const guilty: string[] = [];
        for (const file of roots.filter((root) => existsSync(root)).flatMap(sources)) {
            const source = readFileSync(file, "utf8");
            if (!names.test(source)) continue;
            if ((await takes(file, source)).length > 0) guilty.push(path.relative(ROOT, file));
        }
        expect(guilty).toEqual([]);
    }, 120_000);
});
