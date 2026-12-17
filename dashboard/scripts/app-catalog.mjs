#!/usr/bin/env node
/**
 * Write and sign the published app catalogue (docs/addons-delivery.md).
 *
 *   node scripts/app-catalog.mjs <bundles-index.json> <out-dir> [<app-dir>...]
 *   node scripts/app-catalog.mjs <bundles-index.json> <out-dir> --merge <published-dir> <app-dir>...
 *   node scripts/app-catalog.mjs --bundled
 *
 * The second form writes the module the dashboard image carries every bundled
 * app's shell metadata in (`apps/web/src/lib/apps/bundled-apps.generated.json`).
 *
 * Lists every app under dashboard/apps/ whose package.json has a
 * `polaris.catalog` section, with the bundle the image build just published
 * for it (the Dockerfile's `app-bundles` stage writes <bundles-index.json>).
 * An installed Polaris reads the result at runtime, so an app published after
 * its image was built reaches it without a dashboard update.
 *
 * Signed with the device plugin catalog's key (DEVICE_ADDONS_SIGNING_KEY, a
 * PKCS#8 PEM, key id `addons-2026-11`): the dashboard already trusts its public
 * half (`PLUGIN_CATALOG_KEYS`), and the two catalogues cannot be read as each
 * other - this one says `"kind": "apps"` and has no `plugins` list.
 */

import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readAppPackage } from "./app-package.mjs";
import { assertManifest } from "./app-manifest-rules.mjs";

const KEY_ID = "addons-2026-11";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
const HOST_API = /^\d{1,4}\.\d{1,4}$/;

/**
 * Every app package under dashboard/apps/, as the bundler finds them. Not
 * imported from the bundler, which needs esbuild: this runs with Node alone.
 */
function appPackages(dashboard) {
    const apps = join(dashboard, "apps");
    return readdirSync(apps)
        .map((name) => join(apps, name))
        .filter((dir) => {
            try {
                return Boolean(readAppPackage(dir).polaris);
            } catch {
                return false;
            }
        })
        .sort();
}

/** The default host API an app is written against, as the bundler reads it. */
function defaultHostApi(dashboard) {
    return JSON.parse(readFileSync(join(dashboard, "packages", "app-host", "package.json"), "utf8"))
        .hostApi;
}

/**
 * The catalogue entry for one app package, or null for one that does not opt in.
 * Throws, naming the package, for metadata the dashboard would refuse: a bad
 * entry must stop the publish, never reach installs as a silently dropped app.
 */
export function catalogEntry(pkg, bundle, hostApi, published) {
    const app = pkg.polaris ?? {};
    const about = app.catalog;
    if (!about) return null;
    const fail = (why) => {
        throw new Error(`${pkg.name}: polaris.catalog ${why}`);
    };
    // Every surface declared, even as an empty list (docs/building-apps.md).
    assertManifest(pkg);
    if (!bundle) fail(`names app "${app.id}", which the bundle index does not carry`);
    if (!VERSION.test(pkg.version ?? ""))
        fail(`needs a MAJOR.MINOR.PATCH version, not "${pkg.version}"`);
    const api = app.hostApi ?? hostApi;
    if (!HOST_API.test(api ?? "")) fail(`host API "${api}" is not MAJOR.MINOR`);
    // Optional and shown only; the host API decides (docs/addons-delivery.md).
    if (about.minPolaris !== undefined && !VERSION.test(about.minPolaris))
        fail(`minPolaris "${about.minPolaris}" is not MAJOR.MINOR.PATCH`);
    for (const field of ["name", "summary", "description"]) {
        if (typeof about[field]?.["en-US"] !== "string") fail(`needs ${field}["en-US"]`);
    }
    return {
        id: app.id,
        version: pkg.version,
        hostApi: api,
        ...(about.minPolaris ? { minPolaris: about.minPolaris } : {}),
        name: about.name,
        summary: about.summary,
        description: about.description,
        category: about.category ?? "Tools",
        keywords: about.keywords ?? [],
        ...(about.logo ? { logo: about.logo } : {}),
        ...(about.nav ? { nav: about.nav } : {}),
        permissions: about.permissions ?? [],
        permissionDefs: about.permissionDefs ?? [],
        events: about.events ?? [],
        ...(about.eventNamespaces ? { eventNamespaces: about.eventNamespaces } : {}),
        ...(about.automationTemplates ? { automationTemplates: about.automationTemplates } : {}),
        notificationKinds: about.notificationKinds ?? [],
        // Optional: an entry from before they existed omits it, and a host that predates them ignores it.
        ...(about.notificationSettings ? { notificationSettings: about.notificationSettings } : {}),
        automationSteps: about.automationSteps ?? [],
        ...(about.automationNodes ? { automationNodes: about.automationNodes } : {}),
        ...(about.automationRunErrors ? { automationRunErrors: about.automationRunErrors } : {}),
        ...(about.automationOriginRefs ? { automationOriginRefs: about.automationOriginRefs } : {}),
        sections: about.sections ?? [],
        chatCommands: about.chatCommands ?? [],
        mcpTools: about.mcpTools ?? [],
        mcpSearch: about.mcpSearch ?? [],
        mcpResources: about.mcpResources ?? [],
        mcpPrompts: about.mcpPrompts ?? [],
        launcherCommands: about.launcherCommands ?? [],
        ...(about.provides ? { provides: about.provides } : {}),
        // What the app reads from or answers for another app (app-feeds.ts);
        // left out, the dashboard registers no feed for it.
        ...(about.feeds ? { feeds: about.feeds } : {}),
        ...(about.settingsAt ? { settingsAt: about.settingsAt } : {}),
        // Shell metadata (BUG-0228): how the dashboard draws the app, read from here
        // rather than written into the dashboard for each app.
        ...shellFields(about),
        bundle: { file: bundle.file, digest: bundle.digest, size: bundle.size },
        coreTables: Boolean(about.coreTables),
        published
    };
}

// --- Shell metadata (BUG-0228) -------------------------------------------------
// What the dashboard draws for an app - its icon, its home, its rail, its store
// page - comes from the app's own manifest. The image carries every bundled app's
// copy (`bundledModule`), so a Polaris that never reads the published catalogue
// still draws them; the published entry carries the same fields.

/** The shell fields an app declares, as both the catalogue and the image carry them. */
function shellFields(about) {
    const fields = ["icon", "opensAt", "store"];
    return Object.fromEntries(
        fields.filter((field) => about[field] !== undefined).map((field) => [field, about[field]])
    );
}

/**
 * What the image carries for one bundled app: the words, the nav, the screens
 * and the store metadata, never its tools or prompts (those reach the dashboard
 * with its bundle). Null for a package with no catalogue section.
 */
export function bundledEntry(pkg) {
    const app = pkg.polaris ?? {};
    const about = app.catalog;
    if (!about) return null;
    assertManifest(pkg);
    for (const field of ["name", "summary", "description"]) {
        if (typeof about[field]?.["en-US"] !== "string")
            throw new Error(`${pkg.name}: polaris.catalog needs ${field}["en-US"]`);
    }
    const optional = [
        "settingsAt",
        "capabilities",
        "instanceWide",
        "consent",
        "nav",
        "sections",
        "subapps",
        "uninstallWarning",
        "uninstallWarningWhenDeleting"
    ];
    return {
        id: app.id,
        version: pkg.version,
        name: about.name,
        summary: about.summary,
        description: about.description,
        category: about.category ?? "Tools",
        keywords: about.keywords ?? [],
        // An empty list or a null says "nothing here" (every surface is declared,
        // docs/building-apps.md); the image's copy leaves it out, as before.
        ...Object.fromEntries(
            optional
                .filter(
                    (field) =>
                        about[field] != null &&
                        !(Array.isArray(about[field]) && about[field].length === 0)
                )
                .map((field) => [field, about[field]])
        ),
        ...shellFields(about)
    };
}

/**
 * The file the dashboard imports: every bundled app's shell metadata, sorted by
 * id. Generated, never edited: test/apps/bundled-apps.test.ts fails while it
 * differs from the manifests.
 */
export function bundledModule(packages) {
    const entries = packages
        .map(bundledEntry)
        .filter(Boolean)
        .sort((left, right) => left.id.localeCompare(right.id));
    return `${JSON.stringify(entries, null, 4)}\n`;
}

/** Where the dashboard keeps the generated module. */
export function bundledModulePath(dashboard) {
    return join(dashboard, "apps", "web", "src", "lib", "apps", "bundled-apps.generated.json");
}

/** Every app package's manifest under dashboard/apps/. */
export function appManifests(dashboard) {
    return appPackages(dashboard).map((dir) => readAppPackage(dir));
}
// --- end shell metadata ---------------------------------------------------------

/** The catalogue's bytes for the packages and bundle index given. */
export function buildCatalog(packages, index, hostApi, issued) {
    const apps = packages
        .map((pkg) => catalogEntry(pkg, index.apps?.[pkg.polaris?.id], hostApi, issued))
        .filter(Boolean)
        .sort((left, right) => left.id.localeCompare(right.id));
    return Buffer.from(`${JSON.stringify({ schema: 1, kind: "apps", issued, apps }, null, 2)}\n`);
}

/** The `.sig` file beside the catalogue: the same shape the plugin catalog's is. */
export function signatureFile(bytes, pem, keyId = KEY_ID) {
    return JSON.stringify({
        keyId,
        signature: sign(null, bytes, createPrivateKey(pem)).toString("base64")
    });
}

/**
 * The catalogue an app-only publish puts out: the one already published, with the
 * entries of `fresh` (the apps this run rebuilt) put in its place and every other
 * app's entry kept exactly as it was. The published copy is taken only when its
 * signature checks out against the key this run signs with, so nothing that was
 * put on the release by any other hand is signed over again.
 */
export function mergeCatalog(published, signature, fresh, pem, issued) {
    let sig;
    try {
        sig = JSON.parse(signature);
    } catch {
        throw new Error("the published catalogue's signature is not readable");
    }
    const key = createPublicKey(createPrivateKey(pem));
    if (
        sig?.keyId !== KEY_ID ||
        typeof sig.signature !== "string" ||
        !verify(null, published, key, Buffer.from(sig.signature, "base64"))
    ) {
        throw new Error("the published catalogue is not signed with this key");
    }
    const before = JSON.parse(published.toString("utf8"));
    if (before?.schema !== 1 || before.kind !== "apps" || !Array.isArray(before.apps)) {
        throw new Error("the published catalogue is not an app catalogue");
    }
    const replacing = JSON.parse(fresh.toString("utf8")).apps;
    if (!Array.isArray(replacing) || replacing.length === 0)
        throw new Error("no rebuilt app to put in the catalogue");
    const ids = new Set(replacing.map((app) => app.id));
    const apps = [...before.apps.filter((app) => !ids.has(app.id)), ...replacing].sort(
        (left, right) => left.id.localeCompare(right.id)
    );
    return Buffer.from(`${JSON.stringify({ schema: 1, kind: "apps", issued, apps }, null, 2)}\n`);
}

async function main() {
    const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    if (process.argv[2] === "--bundled") {
        writeFileSync(bundledModulePath(dashboard), bundledModule(appManifests(dashboard)));
        process.stdout.write(`[app-catalog] wrote ${bundledModulePath(dashboard)}\n`);
        return;
    }
    const args = process.argv.slice(2);
    // `--merge <dir>`: an app-only publish, which lists the app dirs it rebuilt
    // and keeps every other entry of the catalogue published in <dir>.
    const at = args.indexOf("--merge");
    const merge = at >= 0 ? args.splice(at, 2)[1] : null;
    const [indexPath, out, ...dirs] = args;
    if (!indexPath || !out || (at >= 0 && (!merge || dirs.length === 0)))
        throw new Error(
            "usage: app-catalog.mjs <bundles-index.json> <out-dir> [--merge <published-dir>] [<app-dir>...]"
        );
    const pem = process.env.DEVICE_ADDONS_SIGNING_KEY;
    if (!pem) throw new Error("DEVICE_ADDONS_SIGNING_KEY is not set");
    const index = JSON.parse(readFileSync(indexPath, "utf8"));
    const packages = (
        dirs.length > 0 ? dirs.map((dir) => resolve(dir)) : appPackages(dashboard)
    ).map((dir) => readAppPackage(dir));
    const issued = new Date().toISOString();
    const built = buildCatalog(packages, index, defaultHostApi(dashboard), issued);
    const bytes = merge
        ? mergeCatalog(
              readFileSync(join(merge, "catalog.json")),
              readFileSync(join(merge, "catalog.json.sig"), "utf8"),
              built,
              pem,
              issued
          )
        : built;
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "catalog.json"), bytes);
    writeFileSync(join(out, "catalog.json.sig"), signatureFile(bytes, pem));
    const listed = JSON.parse(bytes.toString("utf8")).apps.map((app) => app.id);
    process.stdout.write(`[app-catalog] ${listed.length} app(s): ${listed.join(", ") || "none"}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    main().catch((error) => {
        process.stderr.write(`${error.stack ?? error}\n`);
        process.exit(1);
    });
}
