// Which pushes publish an app's bundle alone (scripts/app-only-publish.mjs). The
// rule under test is the conservative one: anything not provably an app's own
// change publishes the dashboard image too, exactly as before.
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import {
    BUNDLED,
    LOCKFILE,
    WEB_PACKAGE,
    classify,
    compareVersions,
    diffPaths,
    nativeAppIds
} from "../app-only-publish.mjs";

const dashboard = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path) => readFileSync(join(dashboard, "..", path), "utf8");
const NATIVE = ["security-scans", "cloud-servers"];

const app = (version = "0.1.0", polaris = {}) => ({
    name: "@polaris-app/bakery",
    version,
    polaris: { id: "bakery", catalog: { name: { "en-US": "Bakery" } }, ...polaris }
});
const bumped = { bakery: { before: app("0.1.0"), after: app("0.1.1") } };
const verdict = (input) => classify({ native: NATIVE, ...input });

test("an app's own files with its version raised publish that app alone", () => {
    assert.deepEqual(
        verdict({
            files: ["dashboard/apps/bakery/src/page.tsx", "dashboard/apps/bakery/package.json"],
            apps: bumped
        }),
        {
            apps: [{ id: "bakery", dir: "bakery" }]
        }
    );
});

test("the app id, not the folder, is what is published", () => {
    const apps = {
        places: {
            before: { ...app("1.0.0"), polaris: { ...app().polaris, id: "home" } },
            after: { ...app("1.0.1"), polaris: { ...app().polaris, id: "home" } }
        }
    };
    assert.deepEqual(verdict({ files: ["dashboard/apps/places/src/a.ts"], apps }), {
        apps: [{ id: "home", dir: "places" }]
    });
});

test("two apps changed together publish both", () => {
    const apps = {
        ...bumped,
        crm: {
            before: {
                ...app("1.0.0"),
                name: "@polaris-app/crm",
                polaris: { ...app().polaris, id: "crm" }
            },
            after: {
                ...app("1.1.0"),
                name: "@polaris-app/crm",
                polaris: { ...app().polaris, id: "crm" }
            }
        }
    };
    assert.deepEqual(
        verdict({
            files: ["dashboard/apps/crm/a.ts", "dashboard/apps/bakery/b.ts"],
            apps
        }).apps.map((entry) => entry.id),
        ["bakery", "crm"]
    );
});

test("anything of Polaris itself publishes everything", () => {
    for (const file of [
        "dashboard/packages/core/src/index.ts",
        "dashboard/packages/ui/src/button.tsx",
        "dashboard/packages/app-host/src/index.ts",
        "dashboard/apps/web/src/app/page.tsx",
        "dashboard/scripts/app-catalog.mjs",
        "dashboard/resources/minecraft/x.java",
        "dashboard/docker/Dockerfile",
        "dashboard/package.json",
        "crates/polaris-core/src/lib.rs",
        ".github/workflows/dashboard-publish.yml",
        "dashboard/apps/extension/src/a.ts"
    ]) {
        assert.ok(verdict({ files: ["dashboard/apps/bakery/a.ts", file], apps: bumped }).all, file);
    }
});

test("an app without a raised version is the image's to deliver", () => {
    assert.match(
        verdict({
            files: ["dashboard/apps/bakery/a.ts"],
            apps: { bakery: { before: app("0.1.1"), after: app("0.1.1") } }
        }).all,
        /did not go up/
    );
    assert.match(
        verdict({
            files: ["dashboard/apps/bakery/a.ts"],
            apps: { bakery: { before: app("0.2.0"), after: app("0.1.9") } }
        }).all,
        /did not go up/
    );
    assert.ok(
        verdict({
            files: ["dashboard/apps/bakery/a.ts"],
            apps: { bakery: { before: app("0.1.0"), after: app("0.1.1-beta") } }
        }).all
    );
});

test("an app's package.json changing beyond its version publishes everything", () => {
    for (const after of [
        { ...app("0.1.1"), dependencies: { zod: "3.25.76" } },
        app("0.1.1", { hostApi: "1.9" }),
        app("0.1.1", { catalog: { name: { "en-US": "Bakery 2" } } }),
        app("0.1.1", { id: "bakery2" })
    ]) {
        assert.ok(
            verdict({
                files: ["dashboard/apps/bakery/package.json"],
                apps: { bakery: { before: app("0.1.0"), after } }
            }).all
        );
    }
});

test("a split manifest's sections and texts are the manifest, not the app's own code", () => {
    for (const file of [
        "dashboard/apps/bakery/manifest/catalog/events.json",
        "dashboard/apps/bakery/manifest/locales/es-ES.json"
    ]) {
        assert.match(
            verdict({ files: ["dashboard/apps/bakery/package.json", file], apps: bumped }).all,
            /manifest/,
            file
        );
    }
    assert.ok(verdict({ files: ["dashboard/apps/bakery/src/manifest/a.ts"], apps: bumped }).apps);
});

test("apps that cannot be delivered alone publish everything", () => {
    const one = (before, after) =>
        verdict({ files: ["dashboard/apps/bakery/a.ts"], apps: { bakery: { before, after } } }).all;
    assert.match(one(null, app("0.1.1")), /new or gone/);
    assert.match(one(app("0.1.0"), null), /new or gone/);
    assert.match(
        one(
            { ...app("0.1.0"), polaris: { id: "bakery" } },
            { ...app("0.1.1"), polaris: { id: "bakery" } }
        ),
        /catalogue/
    );
    const core = { id: "bakery", catalog: { coreTables: true } };
    assert.match(
        one({ ...app("0.1.0"), polaris: core }, { ...app("0.1.1"), polaris: core }),
        /core schema/
    );
    const native = { ...app().polaris, id: "cloud-servers" };
    assert.match(
        one({ ...app("0.1.0"), polaris: native }, { ...app("0.1.1"), polaris: native }),
        /every Polaris/
    );
    assert.match(verdict({ files: ["dashboard/apps/bakery/a.ts"], apps: {} }).all, /new or gone/);
});

test("nothing to judge, or native apps unknown, publishes everything", () => {
    assert.ok(verdict({ files: [], apps: bumped }).all);
    assert.ok(classify({ files: ["dashboard/apps/bakery/a.ts"], apps: bumped, native: [] }).all);
    assert.ok(
        verdict({
            files: [LOCKFILE],
            apps: bumped,
            json: { [LOCKFILE]: { before: {}, after: {} } }
        }).all
    );
});

test("the version bump's echo in the lockfile, the pin and the shell metadata is accepted, and nothing more", () => {
    const lock = (app, pin) => ({
        packages: {
            "apps/web": { devDependencies: { "@polaris-app/bakery": pin, next: "16.0.0" } },
            "apps/bakery": { version: app, dependencies: { zod: "3.25.76" } },
            "node_modules/@polaris-app/bakery": { resolved: "apps/bakery", link: true }
        }
    });
    const pin = (value) => ({ devDependencies: { "@polaris-app/bakery": value, next: "16.0.0" } });
    const shell = (version) => [
        { id: "arcade", version: "0.1.0" },
        { id: "bakery", version, name: { "en-US": "Bakery" } }
    ];
    const files = ["dashboard/apps/bakery/package.json", LOCKFILE, WEB_PACKAGE, BUNDLED];
    const json = {
        [LOCKFILE]: { before: lock("0.1.0", "0.1.0"), after: lock("0.1.1", "0.1.1") },
        [WEB_PACKAGE]: { before: pin("0.1.0"), after: pin("0.1.1") },
        [BUNDLED]: { before: shell("0.1.0"), after: shell("0.1.1") }
    };
    assert.deepEqual(verdict({ files, apps: bumped, json }), {
        apps: [{ id: "bakery", dir: "bakery" }]
    });

    const drift = (file, after) =>
        verdict({ files, apps: bumped, json: { ...json, [file]: { ...json[file], after } } }).all;
    const lockAfter = lock("0.1.1", "0.1.1");
    lockAfter.packages["apps/web"].devDependencies.next = "16.0.1";
    assert.match(drift(LOCKFILE, lockAfter), /apps\/web\.devDependencies\.next/);
    const added = lock("0.1.1", "0.1.1");
    added.packages["node_modules/left-pad"] = { version: "1.3.0" };
    assert.ok(drift(LOCKFILE, added));
    assert.ok(
        drift(WEB_PACKAGE, {
            devDependencies: { "@polaris-app/bakery": "0.1.1", next: "16.0.0", zod: "3.25.76" }
        })
    );
    assert.ok(
        drift(BUNDLED, [
            { id: "arcade", version: "0.1.1" },
            { id: "bakery", version: "0.1.1", name: { "en-US": "Bakery" } }
        ])
    );
    assert.ok(
        drift(BUNDLED, [
            { id: "bakery", version: "0.1.1", name: { "en-US": "Bakery" } },
            { id: "arcade", version: "0.1.0" }
        ])
    );
    assert.ok(
        drift(BUNDLED, [
            { id: "arcade", version: "0.1.0" },
            { id: "bakery", version: "0.1.1", name: { "en-US": "Bakery!" } }
        ])
    );
    // A bump with no change in the app's own folder is not an app release.
    assert.ok(verdict({ files: [LOCKFILE], apps: {}, json }).all);
    // A file that could not be read is never taken as unchanged.
    assert.ok(
        verdict({
            files,
            apps: bumped,
            json: { ...json, [LOCKFILE]: { before: undefined, after: lock("0.1.1", "0.1.1") } }
        }).all
    );
});

test("diffPaths names each differing leaf, a key on one side, and a resized array whole", () => {
    assert.deepEqual(diffPaths({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 3 } }), [["b", "c"]]);
    assert.deepEqual(diffPaths({ a: 1 }, { a: 1, b: 2 }), [["b"]]);
    assert.deepEqual(diffPaths({ a: [1, 2] }, { a: [1, 2, 3] }), [["a"]]);
    assert.deepEqual(diffPaths({ a: [1, 2] }, { a: [1, 3] }), [["a", 1]]);
    assert.deepEqual(diffPaths({ a: { b: 1 } }, { a: [1] }), [["a"]]);
    assert.deepEqual(diffPaths(1, 2), [[]]);
});

test("compareVersions orders MAJOR.MINOR.PATCH numerically and refuses anything else", () => {
    assert.equal(compareVersions("0.1.10", "0.1.9"), 1);
    assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
    assert.equal(compareVersions("0.9.0", "1.0.0"), -1);
    assert.equal(compareVersions("1.0", "1.0.0"), null);
    assert.equal(compareVersions(undefined, "1.0.0"), null);
});

test("reads the native apps from the dashboard's own list", () => {
    assert.deepEqual(nativeAppIds(read("dashboard/apps/web/src/lib/apps/native-apps.ts")).sort(), [
        "cloud-servers",
        "security-scans"
    ]);
    assert.throws(() => nativeAppIds("export const OTHER = {};"));
});

test("a version bump in this repository's real lockfile, pin and shell metadata reads as app-only", () => {
    const places = JSON.parse(read("dashboard/apps/places/package.json"));
    const next = places.version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
    const lock = JSON.parse(read(LOCKFILE));
    const web = JSON.parse(read(WEB_PACKAGE));
    const shell = JSON.parse(read(BUNDLED));
    const bump = (value) => JSON.parse(JSON.stringify(value));
    const lockAfter = bump(lock);
    lockAfter.packages["apps/places"].version = next;
    for (const field of ["dependencies", "devDependencies"]) {
        if (lockAfter.packages["apps/web"][field]?.[places.name])
            lockAfter.packages["apps/web"][field][places.name] = next;
    }
    const webAfter = bump(web);
    for (const field of ["dependencies", "devDependencies"])
        if (webAfter[field]?.[places.name]) webAfter[field][places.name] = next;
    const shellAfter = shell.map((entry) =>
        entry.id === places.polaris.id ? { ...entry, version: next } : entry
    );
    const result = classify({
        files: [
            "dashboard/apps/places/src/index.ts",
            "dashboard/apps/places/package.json",
            LOCKFILE,
            WEB_PACKAGE,
            BUNDLED
        ],
        apps: { places: { before: places, after: { ...places, version: next } } },
        json: {
            [LOCKFILE]: { before: lock, after: lockAfter },
            [WEB_PACKAGE]: { before: web, after: webAfter },
            [BUNDLED]: { before: shell, after: shellAfter }
        },
        native: nativeAppIds(read("dashboard/apps/web/src/lib/apps/native-apps.ts"))
    });
    assert.deepEqual(result, { apps: [{ id: places.polaris.id, dir: "places" }] });
});
