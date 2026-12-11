/**
 * Build an installable app's package into the bundle a dashboard downloads.
 *
 * A bundle is what an app is on a server that installed it: its own code and
 * nothing else. The libraries the dashboard already has - React, Next, zod and
 * every @polaris package - are never inside one. They are left as references
 * the dashboard answers with its own copies when it loads the bundle (see
 * `apps/web/src/lib/app-bundles`), so an app adds its code to memory and not a
 * second React or a second database client.
 *
 * Two halves, built from the same source:
 *
 * - `server/index.cjs`, one CommonJS file the dashboard evaluates in its own
 *   process. Its entry lists the app's extension, its routes (by the path they
 *   answer, which is where they sit under `src/routes`) and its server actions.
 *   Routes and actions are loaded on first use, as they were when Next compiled
 *   them. A `"use client"` module is replaced by references the dashboard
 *   renders with the browser half.
 * - `client/`, ES modules the browser imports, one entry per `"use client"`
 *   module plus the chunks they share. A `"use server"` module is replaced by
 *   calls the dashboard forwards to the server half.
 *
 * The manifest names both, and which shared libraries each half expects.
 *
 *   node packages/app-host/bundler/build.mjs <out-dir> [--build <sha>] [<app-dir>...]
 *
 * Deterministic: the same source and dependencies give the same bytes, so a
 * bundle's digest identifies what was built.
 */

import JSZip from "jszip";
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, relative, resolve, sep } from "node:path";
import { catalogEntry } from "../../../scripts/app-catalog.mjs";
import { assertManifest } from "../../../scripts/app-manifest-rules.mjs";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from "node:fs";

/** The libraries a bundle takes from the dashboard instead of carrying. */
export const SHARED = /^(react|react-dom|next|zod|@polaris\/[a-z0-9-]+)(\/.*)?$/;

/** Bumped when the shape of a bundle changes, so a dashboard can refuse one it
 *  does not know how to load. */
export const BUNDLE_FORMAT = 1;

/**
 * The browsers an app's browser half is compiled for: the ones the dashboard
 * itself is compiled for, which is Next's default browserslist
 * (`next/dist/shared/lib/modern-browserslist-target`: Chrome 64, Edge 79,
 * Firefox 67, Opera 51, Safari 12), so a phone that opens the dashboard can
 * run the apps on it too. Safari is the one exception: esbuild cannot lower
 * destructuring below Safari 14.1 (iOS 14.5), so that is the floor.
 *
 * It used to be `es2022`, which leaves in what Safari before 16.4 cannot even
 * parse - a regular expression with lookbehind (Hospitality), a class static
 * block (the PDF reader in Translate) - and a module that does not parse is a
 * part that never loads on that iPhone, however often it is retried (BUG-0206).
 * Lowered, a lookbehind becomes `new RegExp(...)`, which only the code that
 * uses it can fail on. A test holds this to Next's list.
 */
export const BROWSER_TARGET = [
    "chrome64",
    "edge79",
    "firefox67",
    "opera51",
    "safari14.1",
    "ios14.5"
];

/** A zip's entries carry a date; a fixed one keeps two builds byte-identical. */
const ZIP_DATE = new Date("2000-01-01T00:00:00Z");

const DIRECTIVE = (kind) =>
    new RegExp(`^(?:\\s*(?://[^\\n]*|/\\*[\\s\\S]*?\\*/))*\\s*["']use ${kind}["']`);
const USE_CLIENT = DIRECTIVE("client");
const USE_SERVER = DIRECTIVE("server");

const posix = (path) => path.split(sep).join("/");

function walk(directory, found = []) {
    for (const entry of readdirSync(directory).sort()) {
        const full = join(directory, entry);
        if (statSync(full).isDirectory()) walk(full, found);
        else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) found.push(full);
    }
    return found;
}

/** A module's id inside the bundle: its path under `src`, no extension. */
function moduleId(src, file) {
    return posix(relative(src, file)).replace(/\.tsx?$/, "");
}

/**
 * Every chunk a browser entry imports before it can run, directly or through
 * another chunk, as esbuild's metafile names them. The browser finds these one
 * level at a time - fetch a file, parse it, find its imports, fetch those - so a
 * screen ten chunks deep is ten round trips after the page is already up. The
 * dashboard names them all to the browser with the page instead (BUG-0203), so
 * they are fetched at once. A dynamic `import()` is left out: it is fetched when
 * it is asked for, which is the point of writing one.
 */
function staticImports(outputs, output) {
    const found = new Set();
    const pending = [output];
    while (pending.length > 0) {
        for (const ref of outputs[pending.pop()]?.imports ?? []) {
            if (ref.external || ref.kind !== "import-statement" || found.has(ref.path)) continue;
            found.add(ref.path);
            pending.push(ref.path);
        }
    }
    return [...found].sort();
}

/**
 * How it plugs into core's shared surfaces, from `polaris.integrations`: carried
 * into the manifest as written, so an app built into the image and one delivered
 * later declare it alike. The dashboard checks it field by field where it reads
 * it (`lib/apps/app-integrations.ts`); here only its shape is.
 */
function integrationsOf(name, value) {
    if (value === undefined) return null;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`${name}: polaris.integrations must be an object`);
    }
    return value;
}

/** What an app says about itself, in its package.json under `polaris`. */
function readApp(dir) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const app = pkg.polaris;
    if (!app || typeof app.id !== "string" || typeof app.extension !== "string") {
        throw new Error(
            `${pkg.name}: package.json has no "polaris" section with an id and an extension`
        );
    }
    const [extensionFile, extensionExport] = app.extension.split("#");
    return {
        name: pkg.name,
        version: pkg.version,
        id: app.id,
        extensionFile: resolve(dir, extensionFile),
        extensionExport,
        slot: app.slot ? app.slot.split("#") : null,
        prefetch: Array.isArray(app.prefetch) ? app.prefetch.map((file) => resolve(dir, file)) : [],
        prepare: app.prepare ? resolve(dir, app.prepare) : null,
        assets: app.assets ?? {},
        hostApi: hostApiOf(pkg.name, app.hostApi),
        permissions: permissionsOf(pkg.name, app.permissions),
        integrations: integrationsOf(pkg.name, app.integrations)
    };
}

/**
 * What an app asks to reach, from `polaris.permissions`: written on its OCI
 * manifest so a dashboard holds an update that asks for more than an
 * administrator accepted. Refused when it is not a list of plain names.
 */
function permissionsOf(name, declared) {
    if (declared === undefined) return [];
    if (
        !Array.isArray(declared) ||
        declared.length > 32 ||
        !declared.every((one) => typeof one === "string" && /^[a-z][a-z0-9.:_-]{0,63}$/.test(one))
    ) {
        throw new Error(`${name}: polaris.permissions must be a list of up to 32 plain names`);
    }
    return [...new Set(declared)].sort();
}

/** The host API this workspace's dashboard provides (`@polaris/app-host`). */
export function providedHostApi() {
    const here = dirname(fileURLToPath(import.meta.url));
    return JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")).hostApi;
}

/**
 * The host API an app needs: what it declares, else what the dashboard it is
 * built beside provides - the one it was type-checked against. Refused when it
 * is not `MAJOR.MINOR` or asks for more than that dashboard has, since no
 * dashboard built from this commit could load it.
 */
function hostApiOf(name, declared) {
    const provided = providedHostApi();
    const value = declared ?? provided;
    const [major, minor] = String(value).split(".").map(Number);
    const [hostMajor, hostMinor] = String(provided).split(".").map(Number);
    if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.test(String(value))) {
        throw new Error(`${name}: polaris.hostApi "${value}" is not MAJOR.MINOR`);
    }
    if (major !== hostMajor || minor > hostMinor) {
        throw new Error(
            `${name}: needs host API ${value}, and this dashboard provides ${provided}`
        );
    }
    return value;
}

/**
 * Where a route answers, from where it sits: `routes/places/cameras/page.tsx`
 * is `/places/cameras`, `routes/api/home/[id]/route.ts` is `/api/home/[id]`.
 */
function routePath(routes, file) {
    const path = posix(relative(routes, dirname(file)));
    return `/${path}`.replace(/\/$/, "") || "/";
}

function sharedPlugin(side, used) {
    return {
        name: "polaris-shared",
        setup(build) {
            build.onResolve({ filter: SHARED }, (args) => {
                used.add(args.path);
                return { path: args.path, namespace: "polaris-shared" };
            });
            // A CommonJS module whose exports are the dashboard's copy, looked up
            // when each name is read: the dashboard fills its table in as it
            // starts, and a name read early must still find the real thing.
            build.onLoad({ filter: /.*/, namespace: "polaris-shared" }, (args) => ({
                contents: `module.exports = globalThis[Symbol.for("polaris.app-shared")](${JSON.stringify(side)}, ${JSON.stringify(args.path)});`,
                loader: "js"
            }));
        }
    };
}

/**
 * The browser half of one module of server actions: each a call the dashboard
 * forwards, carrying which action it is under `polaris.app-action-ref`, so the
 * dashboard can keep the call and make it later when Polaris cannot be reached
 * (`hostUi.offline`). Exported for the tests.
 */
export function actionStubSource(appId, moduleId, names) {
    const at = (name) =>
        `${JSON.stringify(appId)}, ${JSON.stringify(moduleId)}, ${JSON.stringify(name)}`;
    const ref = (name) =>
        `{ app: ${JSON.stringify(appId)}, module: ${JSON.stringify(moduleId)}, name: ${JSON.stringify(name)} }`;
    return [
        `const call = globalThis[Symbol.for("polaris.app-action")];`,
        `const ref = Symbol.for("polaris.app-action-ref");`,
        ...names.map(
            (name) =>
                `export const ${name} = Object.assign((...args) => call(${at(name)}, args), { [ref]: ${ref(name)} });`
        )
    ].join("\n");
}

/** In the browser half, a server action is a call the dashboard forwards. */
function actionStubPlugin(app, src, actions) {
    return {
        name: "polaris-actions",
        setup(build) {
            build.onLoad({ filter: /\.tsx?$/ }, (args) => {
                const id = actions.get(args.path);
                if (!id) return undefined;
                const names = actions.names.get(args.path);
                return { contents: actionStubSource(app.id, id, names), loader: "js" };
            });
        }
    };
}

/** In the server half, a client component is a reference the dashboard draws. */
function clientRefPlugin(app, clients) {
    return {
        name: "polaris-client-refs",
        setup(build) {
            build.onLoad({ filter: /\.tsx?$/ }, (args) => {
                const entry = clients.get(args.path);
                if (!entry) return undefined;
                const lines = [`const ref = globalThis[Symbol.for("polaris.app-client-ref")];`];
                for (const name of entry.exports) {
                    const value = `ref(${JSON.stringify(app.id)}, ${JSON.stringify(entry.id)}, ${JSON.stringify(name)})`;
                    lines.push(
                        name === "default"
                            ? `export default ${value};`
                            : `export const ${name} = ${value};`
                    );
                }
                return { contents: lines.join("\n"), loader: "js" };
            });
        }
    };
}

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

async function exportsOf(file) {
    const result = await esbuild.build({
        entryPoints: [file],
        bundle: false,
        write: false,
        metafile: true,
        format: "esm",
        outdir: "out",
        jsx: "automatic",
        logLevel: "silent"
    });
    return Object.values(result.metafile.outputs)[0].exports;
}

/** Build one app. Writes `<out>/<id>/...` and `<out>/<id>.zip`, returns the manifest. */
export async function buildAppBundle(dir, out, build = "") {
    const app = readApp(dir);
    // Every surface declared in its manifest, its API routes held to the ones it
    // serves; a missing key stops the build and names the guide's section.
    assertManifest(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")), dir);
    // What the app stages for its bundle besides code (its icons, say).
    if (app.prepare) execFileSync(process.execPath, [app.prepare], { cwd: dir, stdio: "inherit" });
    const src = join(dir, "src");
    const routesDir = join(src, "routes");
    const files = walk(src);
    const text = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
    const target = join(out, app.id);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });

    const clientFiles = files.filter((file) => USE_CLIENT.test(text.get(file)));
    const actionFiles = files.filter((file) => USE_SERVER.test(text.get(file)));
    const actions = new Map(actionFiles.map((file) => [file, moduleId(src, file)]));
    actions.names = new Map();
    for (const file of actionFiles) {
        const names = await exportsOf(file);
        if (names.includes("default"))
            throw new Error(`${moduleId(src, file)}: a server action module has no default export`);
        actions.names.set(file, names);
    }

    // The browser half first: its entries' exports are what the server half's
    // references name.
    const clientShared = new Set();
    const client = await esbuild.build({
        absWorkingDir: dir,
        entryPoints: clientFiles,
        bundle: true,
        splitting: true,
        format: "esm",
        platform: "browser",
        target: BROWSER_TARGET,
        jsx: "automatic",
        minify: true,
        outdir: join(target, "client"),
        entryNames: "[name]-[hash]",
        chunkNames: "chunk-[hash]",
        metafile: true,
        legalComments: "none",
        define: { "process.env.NODE_ENV": '"production"' },
        plugins: [sharedPlugin("client", clientShared), actionStubPlugin(app, src, actions)],
        logLevel: "warning"
    });
    const clients = new Map();
    for (const [output, meta] of Object.entries(client.metafile.outputs)) {
        if (!meta.entryPoint) continue;
        const file = resolve(dir, meta.entryPoint);
        clients.set(file, {
            id: moduleId(src, file),
            file: posix(relative(target, resolve(dir, output))),
            exports: meta.exports,
            imports: staticImports(client.metafile.outputs, output).map((chunk) =>
                posix(relative(target, resolve(dir, chunk)))
            )
        });
    }

    const routes = files
        .filter(
            (file) => file.startsWith(routesDir + sep) && /[/\\](page\.tsx|route\.ts)$/.test(file)
        )
        .map((file) => ({
            file,
            path: routePath(routesDir, file),
            kind: file.endsWith("page.tsx") ? "page" : "route"
        }));

    const entry = [
        `export { ${app.extensionExport} as extension } from ${JSON.stringify(app.extensionFile)};`,
        "export const routes = {",
        ...routes.map(
            (route) =>
                `  ${JSON.stringify(`${route.kind} ${route.path}`)}: () => import(${JSON.stringify(route.file)}),`
        ),
        "};",
        "export const actions = {",
        ...actionFiles.map(
            (file) =>
                `  ${JSON.stringify(moduleId(src, file))}: () => import(${JSON.stringify(file)}),`
        ),
        "};"
    ].join("\n");

    const serverShared = new Set();
    const server = await esbuild.build({
        absWorkingDir: dir,
        stdin: {
            contents: entry,
            resolveDir: src,
            sourcefile: "polaris-app-entry.js",
            loader: "js"
        },
        bundle: true,
        format: "cjs",
        platform: "node",
        target: "node22",
        jsx: "automatic",
        outfile: join(target, "server", "index.cjs"),
        metafile: true,
        legalComments: "none",
        external: [...NODE_BUILTINS],
        plugins: [sharedPlugin("server", serverShared), clientRefPlugin(app, clients)],
        logLevel: "warning"
    });
    void server;

    // What the app ships besides code, copied as it is.
    const assets = [];
    for (const [name, from] of Object.entries(app.assets)) {
        const source = resolve(dir, from);
        // Something only the image build makes (the login mod's jars need a JDK)
        // is absent from a bundle built anywhere else, and said so.
        if (!existsSync(source)) {
            process.stderr.write(
                `[app-bundles] ${app.id}: no ${name} at ${source}; built without it\n`
            );
            continue;
        }
        for (const file of statSync(source).isDirectory() ? walkAll(source) : [source]) {
            const to = posix(join("assets", name, relative(source, file)));
            mkdirSync(dirname(join(target, to)), { recursive: true });
            writeFileSync(join(target, to), readFileSync(file));
            assets.push(to);
        }
    }

    const manifest = {
        format: BUNDLE_FORMAT,
        id: app.id,
        package: app.name,
        version: app.version,
        build,
        hostApi: app.hostApi,
        server: "server/index.cjs",
        routes: routes.map((route) => `${route.kind} ${route.path}`),
        actions: Object.fromEntries(
            actionFiles.map((file) => [moduleId(src, file), actions.names.get(file)])
        ),
        client: Object.fromEntries(
            [...clients.values()].map((entry) => [
                entry.id,
                { file: entry.file, exports: entry.exports, imports: entry.imports }
            ])
        ),
        shared: { server: [...serverShared].sort(), client: [...clientShared].sort() },
        // The screens someone on one of the app's pages is likely to open next:
        // the dashboard has the browser fetch them while it is idle.
        ...(app.prefetch.length > 0
            ? {
                  prefetch: app.prefetch.map((file) => {
                      if (!clients.has(file))
                          throw new Error(
                              `${app.name}: prefetch names ${file}, which is no "use client" module`
                          );
                      return moduleId(src, file);
                  })
              }
            : {}),
        ...(app.slot
            ? { slot: { module: moduleId(src, resolve(dir, app.slot[0])), name: app.slot[1] } }
            : {}),
        ...(app.integrations ? { integrations: app.integrations } : {})
    };
    writeFileSync(join(target, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

    const zip = new JSZip();
    for (const file of walkAll(target).sort()) {
        zip.file(posix(relative(target, file)), readFileSync(file), {
            date: ZIP_DATE,
            createFolders: false
        });
    }
    const bytes = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 9 },
        platform: "UNIX"
    });
    const archive = join(out, `${app.id}.zip`);
    writeFileSync(archive, bytes);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    // What it asks to reach rides on the OCI manifest, not in the zip, so a
    // bundle's digest does not move with it.
    return { manifest, archive, digest, size: bytes.length, permissions: app.permissions };
}

function walkAll(directory, found = []) {
    for (const entry of readdirSync(directory).sort()) {
        const full = join(directory, entry);
        if (statSync(full).isDirectory()) walkAll(full, found);
        else found.push(full);
    }
    return found;
}

/**
 * The newest line of an app's CHANGELOG.md - its first list item - which the
 * updates screen shows beside an available build. None when there is no file.
 */
export function changeLine(dir) {
    const file = join(dir, "CHANGELOG.md");
    if (!existsSync(file)) return undefined;
    const line = readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((text) => /^\s*[-*]\s+\S/.test(text));
    return line
        ? line
              .replace(/^\s*[-*]\s+/, "")
              .trim()
              .slice(0, 300)
        : undefined;
}

/** The app packages in this workspace: every one with a `polaris` section. */
export function appPackages(dashboard) {
    const apps = join(dashboard, "apps");
    return readdirSync(apps)
        .map((name) => join(apps, name))
        .filter((dir) => {
            try {
                return Boolean(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).polaris);
            } catch {
                return false;
            }
        })
        .sort();
}

/** The empty JSON object an OCI artifact carries as its config. */
const EMPTY_CONFIG = {
    mediaType: "application/vnd.oci.empty.v1+json",
    digest: `sha256:${createHash("sha256").update("{}").digest("hex")}`,
    size: 2
};

/**
 * The OCI manifest a bundle is published under: the zip as its one layer.
 *
 * Written here rather than by whatever pushes it, and byte for byte what is
 * pushed, so its digest is known before anything is published - which is what
 * lets the registry keep exactly the bundles the latest dashboard names.
 */
export function ociManifest(id, digest, size, about = {}) {
    // What a dashboard reads off the app's channel before it downloads anything
    // (`lib/app-bundles/releases.ts`). On the manifest rather than in the zip, so
    // a new commit that leaves the app alone leaves its bundle's digest alone.
    const annotations = Object.fromEntries(
        [
            ["org.opencontainers.image.version", about.version],
            ["org.opencontainers.image.revision", about.revision],
            ["vnd.polaris.app.host-api", about.hostApi],
            ["vnd.polaris.app.notes", about.notes],
            ["vnd.polaris.app.permissions", about.permissions]
        ].filter(([, value]) => typeof value === "string" && value.length > 0)
    );
    const bytes = JSON.stringify({
        schemaVersion: 2,
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        artifactType: "application/vnd.polaris.app-bundle.v1+zip",
        config: EMPTY_CONFIG,
        layers: [
            {
                mediaType: "application/zip",
                digest,
                size,
                annotations: { "org.opencontainers.image.title": `${id}.zip` }
            }
        ],
        ...(Object.keys(annotations).length > 0 ? { annotations } : {})
    });
    return { bytes, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
}

/** What an image's own catalog entries say they were published at: a fixed
 *  date, so an index built twice from the same sources reads the same. */
const IMAGE_PUBLISHED = "1970-01-01T00:00:00.000Z";

async function main() {
    const args = process.argv.slice(2);
    const out = args.shift();
    if (!out) throw new Error("usage: build.mjs <out-dir> [--build <sha>] [<app-dir>...]");
    let build = "";
    const dirs = [];
    while (args.length > 0) {
        const arg = args.shift();
        if (arg === "--build") build = args.shift() ?? "";
        else dirs.push(resolve(arg));
    }
    const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const index = { format: BUNDLE_FORMAT, build, apps: {} };
    for (const dir of dirs.length > 0 ? dirs : appPackages(dashboard)) {
        const { manifest, digest, size, permissions } = await buildAppBundle(
            dir,
            resolve(out),
            build
        );
        const oci = ociManifest(manifest.id, digest, size, {
            version: manifest.version,
            hostApi: manifest.hostApi,
            revision: process.env.POLARIS_BUILD_SHA || undefined,
            notes: changeLine(dir),
            permissions: permissions.length > 0 ? permissions.join(",") : undefined
        });
        writeFileSync(join(resolve(out), `${manifest.id}.oci.json`), oci.bytes);
        const ref = { file: `${manifest.id}.zip`, digest, size };
        // The app's catalog entry rides in the index, so the image registers the
        // apps it carries from their own manifests without the published catalog.
        const catalog = catalogEntry(
            JSON.parse(readFileSync(join(dir, "package.json"), "utf8")),
            ref,
            manifest.hostApi,
            IMAGE_PUBLISHED
        );
        index.apps[manifest.id] = { ...ref, manifest: oci.digest, ...(catalog ? { catalog } : {}) };
        process.stdout.write(
            `[app-bundles] ${manifest.id}: ${(size / 1024).toFixed(0)} KiB ${digest}\n`
        );
    }
    writeFileSync(join(resolve(out), "index.json"), `${JSON.stringify(index, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    main().catch((error) => {
        process.stderr.write(`${error.stack ?? error}\n`);
        process.exit(1);
    });
}
