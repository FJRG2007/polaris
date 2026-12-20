// Every surface an app's manifest has to declare (scripts/app-manifest-rules.mjs,
// docs/building-apps.md): a missing key stops the build and names the app, the
// key and the guide's section; an empty list is fine.
import test from "node:test";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { catalogEntry } from "../app-catalog.mjs";
import { SURFACES, assertManifest, manifestProblems } from "../app-manifest-rules.mjs";
import { readAppPackage } from "../app-package.mjs";
import { mkdirSync, mkdtempSync, readdirSync, existsSync } from "node:fs";

const dashboard = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function complete() {
    const catalog = {
        name: { "en-US": "Bakery", "es-ES": "Panaderia" },
        summary: { "en-US": "Run a bakery.", "es-ES": "Lleva una panaderia." },
        description: { "en-US": "Orders and ovens.", "es-ES": "Pedidos y hornos." },
        category: "Tools",
        keywords: [],
        icon: "Package",
        opensAt: "/x/bakery",
        store: {},
        nav: null,
        settingsAt: null,
        userSettingsAt: null,
        provides: {
            overviewCards: [],
            deckActions: [],
            automationNodes: [],
            backupSources: [],
            favorites: false,
            searchRecords: false
        }
    };
    for (const surface of SURFACES) if (!(surface.key in catalog)) catalog[surface.key] = [];
    return {
        name: "@polaris-app/bakery",
        version: "1.0.0",
        polaris: { id: "bakery", integrations: {}, catalog }
    };
}

test("a manifest declaring every surface, all of them empty, passes", () => {
    assert.deepEqual(manifestProblems(complete()), []);
});

test("each missing surface fails, naming the app, the key and the guide's section", () => {
    for (const surface of SURFACES) {
        const pkg = complete();
        delete pkg.polaris.catalog[surface.key];
        const problems = manifestProblems(pkg);
        assert.equal(problems.length, 1, surface.key);
        assert.match(problems[0], /@polaris-app\/bakery \(bakery\)/);
        assert.match(problems[0], new RegExp(`polaris\\.catalog\\.${surface.key} is missing`));
        assert.match(problems[0], new RegExp(`docs/building-apps\\.md#${surface.section}`));
    }
});

test("a missing integrations block or catalog fails", () => {
    const pkg = complete();
    delete pkg.polaris.integrations;
    assert.match(manifestProblems(pkg)[0], /polaris\.integrations is missing/);
    assert.match(manifestProblems({ name: "x", polaris: { id: "x" } })[0], /no polaris\.catalog/);
});

test("a surface with no host reader must stay empty, so nothing declared is ignored", () => {
    for (const surface of SURFACES.filter((one) => one.empty)) {
        const pkg = complete();
        pkg.polaris.catalog[surface.key] =
            surface.key === "userSettingsAt" ? "/x/bakery/me" : [{ id: "something" }];
        assert.match(
            manifestProblems(pkg)[0],
            new RegExp(`polaris\\.catalog\\.${surface.key} must be`),
            surface.key
        );
    }
});

test("shapes are checked: provides needs every list and flag", () => {
    const pkg = complete();
    pkg.polaris.catalog.provides = { overviewCards: [] };
    assert.match(manifestProblems(pkg)[0], /provides must be/);
});

test("every shown word needs en-US and es-ES; search keywords are exempt", () => {
    const pkg = complete();
    pkg.polaris.catalog.permissionDefs = [{ key: "bakery.use", label: { "en-US": "Take orders" } }];
    pkg.polaris.catalog.sections = [
        {
            label: { "en-US": "Ovens", "es-ES": "Hornos" },
            path: "/x/bakery/ovens",
            keywords: [{ "en-US": "bread" }]
        }
    ];
    assert.deepEqual(
        manifestProblems(pkg).map((problem) => problem.replace(/ - .*/, "")),
        ["@polaris-app/bakery (bakery): polaris.catalog.permissionDefs[0].label.es-ES is missing"]
    );
});

test("apiRoutes is held to the folders under src/routes/api", () => {
    const dir = mkdtempSync(join(tmpdir(), "bakery-"));
    mkdirSync(join(dir, "src", "routes", "api", "bakery"), { recursive: true });
    const pkg = complete();
    assert.match(
        manifestProblems(pkg, dir)[0],
        /apiRoutes is \[\], but src\/routes\/api serves \["\/api\/bakery"\]/
    );
    pkg.polaris.catalog.apiRoutes = ["/api/bakery"];
    assert.deepEqual(manifestProblems(pkg, dir), []);
});

test("the build and the catalog refuse an incomplete manifest", () => {
    const pkg = complete();
    delete pkg.polaris.catalog.mcpTools;
    assert.throws(() => assertManifest(pkg), /polaris\.catalog\.mcpTools is missing/);
    assert.throws(
        () =>
            catalogEntry(
                pkg,
                { file: "bakery.zip", digest: "sha256:x", size: 1 },
                "1.0",
                "2026-12-02T00:00:00.000Z"
            ),
        /mcpTools is missing/
    );
});

test("every app under dashboard/apps declares every surface", () => {
    const apps = join(dashboard, "apps");
    for (const name of readdirSync(apps)) {
        const file = join(apps, name, "package.json");
        if (!existsSync(file)) continue;
        const pkg = readAppPackage(file);
        if (!pkg.polaris) continue;
        assert.deepEqual(manifestProblems(pkg, join(apps, name)), [], name);
    }
});

test("an organization permission without a group in every locale fails, naming it", () => {
    const pkg = complete();
    pkg.polaris.orgPermissionDefs = [
        { key: "bakery.manage", label: { "en-US": "Run the ovens", "es-ES": "Llevar los hornos" } }
    ];
    const problems = manifestProblems(pkg);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /orgPermissionDefs\[0\] \(bakery\.manage\)\.area is missing/);

    pkg.polaris.orgPermissionDefs[0].area = { "en-US": "Bakery" };
    assert.equal(manifestProblems(pkg).length, 1);

    pkg.polaris.orgPermissionDefs[0].area = { "en-US": "Bakery", "es-ES": "Panaderia" };
    assert.deepEqual(manifestProblems(pkg), []);
});

test("an app's organization permissions are one group", () => {
    const pkg = complete();
    const label = { "en-US": "Run it", "es-ES": "Llevarlo" };
    pkg.polaris.orgPermissionDefs = [
        { key: "bakery.ovens", label, area: { "en-US": "Bakery", "es-ES": "Panaderia" } },
        { key: "bakery.orders", label, area: { "en-US": "Work", "es-ES": "Trabajo" } }
    ];
    assert.match(manifestProblems(pkg).join("\n"), /one app is one group/);
});

test("every bundled app's organization permissions pass the group rule", () => {
    const apps = join(dashboard, "apps");
    for (const name of readdirSync(apps)) {
        const file = join(apps, name, "package.json");
        if (!existsSync(file)) continue;
        const pkg = readAppPackage(file);
        if (!pkg.polaris?.orgPermissionDefs) continue;
        const problems = manifestProblems(pkg).filter((problem) =>
            problem.includes("orgPermissionDefs")
        );
        assert.deepEqual(problems, [], name);
    }
});

test("a notification setting the host would refuse fails the build", () => {
    const text = { "en-US": "Calls", "es-ES": "Llamadas" };
    const options = (count) =>
        Array.from({ length: count }, (_, index) => ({ value: `option-${index}`, label: text }));
    const setting = (changes = {}) => ({
        id: "ringCalls",
        label: text,
        description: text,
        options: options(8),
        default: "option-0",
        ...changes
    });
    const problems = (settings) => {
        const pkg = complete();
        pkg.polaris.catalog.notificationSettings = settings;
        return manifestProblems(pkg);
    };
    assert.deepEqual(problems([setting()]), []);
    const one = { value: "All", label: text };
    for (const bad of [
        setting({ options: options(9) }),
        setting({ options: options(1) }),
        setting({ id: "ring-calls" }),
        setting({ options: [one, ...options(2)], default: "option-0" })
    ]) {
        assert.equal(problems([bad]).length, 1);
        assert.match(problems([bad])[0], /2 to 8 distinct options/);
    }
    const many = Array.from({ length: 9 }, (_, index) => setting({ id: `ring${index}` }));
    assert.match(problems(many)[0], /at most 8/);
});
