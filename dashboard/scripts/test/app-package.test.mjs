/**
 * A manifest split across files assembles into exactly what the same manifest
 * written inline parses to, so nothing downstream - the bundle, the catalog,
 * the image's copy, a host old or new - can tell which way an app wrote it.
 */

import test from "node:test";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { appManifests } from "../app-catalog.mjs";
import { splitManifest } from "../app-manifest-split.mjs";
import { manifestProblems } from "../app-manifest-rules.mjs";
import { MANIFEST_DIR, appPackages, assembleAppPackage, readAppPackage } from "../app-package.mjs";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
    existsSync
} from "node:fs";

const apps = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps");

/** A folder holding `files` (path -> JSON value), gone when `run` returns. */
function inFolder(files, run) {
    const dir = mkdtempSync(join(tmpdir(), "app-package-"));
    try {
        for (const [file, value] of Object.entries(files)) {
            mkdirSync(dirname(join(dir, file)), { recursive: true });
            writeFileSync(join(dir, file), JSON.stringify(value));
        }
        return run(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const inline = {
    name: "@polaris-app/bakery",
    polaris: {
        id: "bakery",
        catalog: {
            name: { "en-US": "Bakery", "es-ES": "Panadería" },
            events: [{ name: "bakery.baked", label: { "en-US": "Baked", "es-ES": "Horneado" } }]
        }
    }
};

test("an inline manifest comes back exactly as parsed", () => {
    inFolder({}, (dir) => assert.deepEqual(assembleAppPackage(inline, dir), inline));
});

test("a section file replaces the reference, anywhere in the manifest", () => {
    const split = {
        ...inline,
        polaris: {
            id: "bakery",
            catalog: { name: inline.polaris.catalog.name, events: { $ref: "manifest/events.json" } }
        }
    };
    inFolder({ "manifest/events.json": inline.polaris.catalog.events }, (dir) => {
        assert.deepEqual(assembleAppPackage(split, dir), inline);
    });
});

test("a %key% becomes the text of every locale that has it, en-US first", () => {
    const split = {
        ...inline,
        polaris: {
            id: "bakery",
            locales: "manifest/locales",
            catalog: { name: "%name%", events: [{ name: "bakery.baked", label: "%baked%" }] }
        }
    };
    const files = {
        "manifest/locales/es-ES.json": { name: "Panadería", baked: "Horneado" },
        "manifest/locales/en-US.json": { name: "Bakery", baked: "Baked" }
    };
    inFolder(files, (dir) => {
        const result = assembleAppPackage(split, dir);
        assert.deepEqual(result, inline);
        assert.equal(JSON.stringify(result), JSON.stringify(inline));
        assert.equal(result.polaris.locales, undefined);
    });
});

test("a text a locale lacks is left out of that locale, so the rules name it", () => {
    const split = {
        ...inline,
        polaris: { id: "bakery", locales: "manifest/locales", catalog: { name: "%name%" } }
    };
    inFolder({ "manifest/locales/en-US.json": { name: "Bakery" } }, (dir) => {
        const result = assembleAppPackage(split, dir);
        assert.deepEqual(result.polaris.catalog.name, { "en-US": "Bakery" });
    });
});

test("it refuses what it cannot assemble, naming the problem", () => {
    const base = { name: "@polaris-app/bakery" };
    inFolder({ "manifest/locales/en-US.json": { used: "A" } }, (dir) => {
        const polaris = (catalog) => ({
            ...base,
            polaris: { id: "bakery", locales: "manifest/locales", catalog }
        });
        assert.throws(
            () => assembleAppPackage(polaris({ a: "%missing%" }), dir),
            /"%missing%" has no en-US entry/
        );
        assert.throws(
            () => assembleAppPackage(polaris({ a: "text" }), dir),
            /never used, first "%used%"/
        );
    });
    inFolder({}, (dir) => {
        const ref = (path) => ({
            ...base,
            polaris: { id: "bakery", catalog: { a: { $ref: path } } }
        });
        assert.throws(
            () => assembleAppPackage(ref("../outside.json"), dir),
            /leaves the app folder/
        );
        assert.throws(() => assembleAppPackage(ref("/etc/passwd.json"), dir), /relative path/);
        assert.throws(
            () => assembleAppPackage(ref("sections/a.json"), dir),
            /must be under manifest\//
        );
        assert.throws(() => assembleAppPackage(ref("manifest/a.txt"), dir), /\.json file/);
        assert.throws(() => assembleAppPackage(ref("manifest/none.json"), dir), /not there/);
        assert.throws(
            () =>
                assembleAppPackage(
                    { ...base, polaris: { id: "bakery", locales: "manifest/locales" } },
                    dir
                ),
            /not a folder inside the app/
        );
    });
    inFolder({ "manifest/locales/es-ES.json": { a: "A" } }, (dir) => {
        assert.throws(
            () =>
                assembleAppPackage(
                    { ...base, polaris: { id: "bakery", locales: "manifest/locales" } },
                    dir
                ),
            /has no en-US\.json/
        );
    });
    inFolder({ "manifest/loop.json": { $ref: "manifest/loop.json" } }, (dir) => {
        assert.throws(
            () =>
                assembleAppPackage(
                    { ...base, polaris: { id: "bakery", catalog: { $ref: "manifest/loop.json" } } },
                    dir
                ),
            /nests too deeply/
        );
    });
});

test("an app whose manifest cannot be assembled is still listed, so it stops the publish", () => {
    const files = {
        "apps/bakery/package.json": {
            name: "@polaris-app/bakery",
            polaris: { id: "bakery", catalog: { $ref: "manifest/none.json" } }
        },
        "apps/web/package.json": { name: "web" },
        "apps/notes/readme.json": {}
    };
    inFolder(files, (dir) => {
        assert.deepEqual(appPackages(dir), [join(dir, "apps", "bakery")]);
        assert.throws(
            () => appManifests(dir),
            /manifest\/none\.json" names a file that is not there/
        );
        writeFileSync(join(dir, "apps", "web", "package.json"), "{");
        assert.throws(() => appPackages(dir), SyntaxError);
    });
});

/** Every file a module of scripts/ imports from its own folder, itself included. */
function localImports(file, seen = new Set()) {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const [, next] of readFileSync(file, "utf8").matchAll(/from "(\.\.?\/[^"]+)"/g))
        localImports(join(dirname(file), next), seen);
    return seen;
}

test("the catalogue job checks out every script it runs and every split manifest", () => {
    const root = join(apps, "..", "..");
    const workflow = readFileSync(
        join(root, ".github", "workflows", "dashboard-publish.yml"),
        "utf8"
    );
    const job = workflow.slice(
        workflow.indexOf("\n  app-catalog:"),
        workflow.indexOf("\n  provider-catalog:")
    );
    const listed = /sparse-checkout: \|\r?\n((?: {12}\S.*\r?\n)+)/
        .exec(job)[1]
        .split(/\r?\n/)
        .map((line) => line.trim());
    for (const entry of ["scripts/app-catalog.mjs", "scripts/test/app-catalog.test.mjs"]) {
        for (const file of localImports(join(root, "dashboard", entry))) {
            const path = relative(root, file).split(sep).join("/");
            assert.ok(listed.includes(path), `${path} is not checked out`);
        }
    }
    assert.ok(listed.includes(`dashboard/apps/*/${MANIFEST_DIR}/**`));
});

/** Every app folder with a manifest, with its package as it is on disk. */
const real = readdirSync(apps)
    .filter((name) => existsSync(join(apps, name, "package.json")))
    .map((name) => ({
        name,
        dir: join(apps, name),
        raw: JSON.parse(readFileSync(join(apps, name, "package.json"), "utf8"))
    }))
    .filter((app) => app.raw.polaris);

test("every real manifest, split and put back together, is itself", () => {
    assert.ok(real.length >= 10);
    for (const app of real) {
        const whole = readAppPackage(app.dir);
        const { files, pkg } = splitManifest(whole, {
            minLines: 10,
            keep: ["orgPermissionDefs", "shareSubjects", "linkPreview"]
        });
        const back = inFolder(files, (dir) => assembleAppPackage(pkg, dir));
        assert.equal(JSON.stringify(back.polaris), JSON.stringify(whole.polaris), app.name);
    }
});

test("an assembled manifest holds no reference, no %key% and no locales folder", () => {
    for (const app of real) {
        const text = JSON.stringify(readAppPackage(app.dir).polaris);
        assert.doesNotMatch(text, /"\$ref"/, app.name);
        assert.doesNotMatch(text, /"%[A-Za-z0-9_.:-]+%"/, app.name);
        assert.equal(readAppPackage(app.dir).polaris.locales, undefined, app.name);
    }
});

test("the apps that are split still declare every surface once assembled", () => {
    const split = real.filter(
        (app) => JSON.stringify(app.raw.polaris).includes('"$ref"') || app.raw.polaris.locales
    );
    assert.ok(split.length >= 2, "the proof apps are split");
    for (const app of split) {
        assert.deepEqual(manifestProblems(readAppPackage(app.dir), app.dir), [], app.name);
    }
});

test("code that imports an app's package.json reads sections that are written inline", () => {
    // `import manifest from "../../package.json"` sees the file as it is on
    // disk: a section it reads cannot be a reference or hold a %key%.
    const walk = (dir) =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory()
                ? walk(join(dir, entry.name))
                : /\.tsx?$/.test(entry.name)
                  ? [join(dir, entry.name)]
                  : []
        );
    for (const app of real) {
        const src = join(app.dir, "src");
        if (!existsSync(src)) continue;
        for (const file of walk(src)) {
            const text = readFileSync(file, "utf8");
            if (!/from "(\.\.\/)+package\.json"/.test(text)) continue;
            for (const [, section] of text.matchAll(
                /manifest\.polaris\.(?:catalog\.)?([A-Za-z]+)/g
            )) {
                if (section === "id") continue;
                const value = app.raw.polaris[section] ?? app.raw.polaris.catalog?.[section];
                const written = JSON.stringify(value ?? null);
                assert.doesNotMatch(
                    written,
                    /"\$ref"|"%[A-Za-z0-9_.:-]+%"/,
                    `${app.name}: ${file} reads ${section}`
                );
            }
        }
    }
});
