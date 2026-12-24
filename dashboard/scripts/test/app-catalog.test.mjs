// The published app catalogue's writer (scripts/app-catalog.mjs): what it lists,
// and that metadata the dashboard would refuse stops the publish.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { buildCatalog, catalogEntry, mergeCatalog, signatureFile } from "../app-catalog.mjs";

const bundle = {
    file: "bakery.zip",
    digest: `sha256:${"b".repeat(64)}`,
    size: 2048,
    manifest: `sha256:${"c".repeat(64)}`
};
const about = {
    minPolaris: "0.1.140",
    name: { "en-US": "Bakery", "es-ES": "Panaderia" },
    summary: { "en-US": "Run a bakery.", "es-ES": "Lleva una panaderia." },
    description: { "en-US": "Orders and ovens.", "es-ES": "Pedidos y hornos." },
    ...emptySurfaces()
};

/** Every surface the rules require, declared empty (docs/building-apps.md). */
function emptySurfaces() {
    const lists = [
        "keywords",
        "sections",
        "permissions",
        "permissionDefs",
        "events",
        "automationSteps",
        "automationNodes",
        "notificationKinds",
        "mcpTools",
        "mcpSearch",
        "mcpResources",
        "mcpPrompts",
        "polarTools",
        "apiRoutes",
        "launcherCommands",
        "chatCommands",
        "chatComponents",
        "deepLinks",
        "auditTypes"
    ];
    return {
        ...Object.fromEntries(lists.map((key) => [key, []])),
        category: "Tools",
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
}
const pkg = (catalog = about, extra = {}) => ({
    name: "@polaris-app/bakery",
    version: "1.2.3",
    polaris: { id: "bakery", integrations: {}, ...extra, catalog }
});
const ISSUED = "2026-11-28T00:00:00.000Z";

test("lists only the apps that opt in, with the bundle the build published", () => {
    const other = { name: "@polaris-app/other", version: "1.0.0", polaris: { id: "other" } };
    const listed = JSON.parse(
        buildCatalog([pkg(), other], { apps: { bakery: bundle } }, "1.2", ISSUED).toString("utf8")
    );
    assert.equal(listed.kind, "apps");
    assert.deepEqual(
        listed.apps.map((app) => app.id),
        ["bakery"]
    );
    assert.deepEqual(listed.apps[0].bundle, {
        file: "bakery.zip",
        digest: bundle.digest,
        size: 2048
    });
    assert.equal(listed.apps[0].hostApi, "1.2");
});

test("takes the app's own host API over the default", () => {
    assert.equal(
        catalogEntry(pkg(about, { hostApi: "1.3" }), bundle, "1.2", ISSUED).hostApi,
        "1.3"
    );
});

test("carries the feeds an app provides and consumes, and none when it declares none", () => {
    const feeds = {
        provides: [{ contract: "oven-ledger/1", permission: "bakery.manage" }],
        consumes: []
    };
    assert.deepEqual(catalogEntry(pkg({ ...about, feeds }), bundle, "1.2", ISSUED).feeds, feeds);
    assert.equal("feeds" in catalogEntry(pkg(), bundle, "1.2", ISSUED), false);
});

test("stops the publish on an app it could not list correctly", () => {
    assert.throws(() => catalogEntry(pkg(), undefined, "1.2", ISSUED), /bundle index/);
    assert.throws(
        () => catalogEntry(pkg({ ...about, minPolaris: "soon" }), bundle, "1.2", ISSUED),
        /minPolaris/
    );
    assert.equal(
        catalogEntry(pkg({ ...about, minPolaris: undefined }), bundle, "1.2", ISSUED).minPolaris,
        undefined
    );
    assert.throws(() => catalogEntry(pkg({ ...about, name: {} }), bundle, "1.2", ISSUED), /name/);
});

test("signs the exact bytes, in the plugin catalog's signature shape", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const bytes = buildCatalog([pkg()], { apps: { bakery: bundle } }, "1.2", ISSUED);
    const sig = JSON.parse(
        signatureFile(bytes, privateKey.export({ format: "pem", type: "pkcs8" }))
    );
    assert.equal(sig.keyId, "addons-2026-11");
    assert.ok(verify(null, bytes, publicKey, Buffer.from(sig.signature, "base64")));
});

test("an app-only publish puts its apps into the published catalogue and keeps every other entry", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" });
    const other = {
        ...pkg(),
        name: "@polaris-app/other",
        polaris: { id: "other", integrations: {}, catalog: about }
    };
    const index = { apps: { bakery: bundle, other: { ...bundle, file: "other.zip" } } };
    const published = buildCatalog([pkg(), other], index, "1.2", ISSUED);
    const newer = { ...bundle, digest: `sha256:${"d".repeat(64)}` };
    const fresh = buildCatalog(
        [{ ...pkg(), version: "1.2.4" }],
        { apps: { bakery: newer } },
        "1.2",
        "2026-12-02T00:00:00.000Z"
    );
    const merged = JSON.parse(
        mergeCatalog(
            published,
            signatureFile(published, pem),
            fresh,
            pem,
            "2026-12-02T00:00:00.000Z"
        ).toString("utf8")
    );
    assert.equal(merged.kind, "apps");
    assert.equal(merged.issued, "2026-12-02T00:00:00.000Z");
    assert.deepEqual(
        merged.apps.map((app) => app.id),
        ["bakery", "other"]
    );
    assert.equal(merged.apps[0].version, "1.2.4");
    assert.equal(merged.apps[0].bundle.digest, newer.digest);
    assert.deepEqual(merged.apps[1], JSON.parse(published.toString("utf8")).apps[1]);
});

test("a published catalogue that does not check out is never signed over again", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" });
    const elsewhere = generateKeyPairSync("ed25519").privateKey.export({
        format: "pem",
        type: "pkcs8"
    });
    const published = buildCatalog([pkg()], { apps: { bakery: bundle } }, "1.2", ISSUED);
    const fresh = buildCatalog([pkg()], { apps: { bakery: bundle } }, "1.2", ISSUED);
    const tampered = Buffer.from(published.toString("utf8").replace("Bakery", "Bakerz"));
    assert.throws(
        () => mergeCatalog(tampered, signatureFile(published, pem), fresh, pem, ISSUED),
        /not signed/
    );
    assert.throws(
        () => mergeCatalog(published, signatureFile(published, elsewhere), fresh, pem, ISSUED),
        /not signed/
    );
    assert.throws(() => mergeCatalog(published, "not json", fresh, pem, ISSUED), /not readable/);
    const plugins = Buffer.from(JSON.stringify({ schema: 1, kind: "plugins", plugins: [] }));
    assert.throws(
        () => mergeCatalog(plugins, signatureFile(plugins, pem), fresh, pem, ISSUED),
        /not an app catalogue/
    );
    const empty = buildCatalog([], { apps: {} }, "1.2", ISSUED);
    assert.throws(
        () => mergeCatalog(published, signatureFile(published, pem), empty, pem, ISSUED),
        /no rebuilt app/
    );
});
