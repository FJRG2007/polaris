/**
 * BUG-0203: a Hospitality screen is a browser module the dashboard imports
 * once the page has hydrated, and it imports its chunks, which import theirs:
 * the service screen was 91 files found ten levels deep, one round trip per
 * level, before its first request for data could leave. The bundle now lists
 * every chunk each module needs, and the page names them all to the browser
 * up front.
 */

import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/apps/install-presence", () => ({
    isAppInstalled: async () => false,
    invalidateInstallPresence: () => undefined
}));
// What the dashboard hands an app's server half and nothing here draws with.
vi.mock("@polaris/auth", () => ({}));
vi.mock("@polaris/ssh", () => ({}));
vi.mock("@polaris/deploy", () => ({}));
vi.mock("@polaris/storage", () => ({}));
vi.mock("@polaris/hostd-client", () => ({}));

const DASHBOARD = resolve(__dirname, "../../../../..");
const BUNDLER = pathToFileURL(join(DASHBOARD, "packages/app-host/bundler/build.mjs")).href;

type Entry = { file: string; exports: string[]; imports?: string[] };
type Manifest = { client: Record<string, Entry> };

let root = "";
let manifest: Manifest = { client: {} };

beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "polaris-hospitality-preload-"));
    const { buildAppBundle } = (await import(/* @vite-ignore */ BUNDLER)) as {
        buildAppBundle: (dir: string, out: string, build: string) => Promise<{ manifest: Manifest }>;
    };
    ({ manifest } = await buildAppBundle(join(DASHBOARD, "apps/hospitality"), root, "test"));
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The chunks a built file imports statically, read from the file itself. */
function importsIn(file: string, seen = new Set<string>()): Set<string> {
    const source = readFileSync(join(root, "hospitality", file), "utf8");
    for (const match of source.matchAll(/(?:from|import)\s*"\.\/(chunk-[A-Za-z0-9]+\.js)"/g)) {
        const chunk = `client/${match[1]}`;
        if (seen.has(chunk)) continue;
        seen.add(chunk);
        importsIn(chunk, seen);
    }
    return seen;
}

describe("Hospitality's bundle names what each screen needs (BUG-0203)", () => {
    it("lists every chunk a browser module imports, at any depth, and only those", () => {
        const entries = Object.entries(manifest.client);
        expect(entries.length).toBeGreaterThan(50);
        for (const [id, entry] of entries) {
            expect([...importsIn(entry.file)].sort(), id).toEqual(entry.imports);
        }
        // The screen a waiter opens first is the deepest one.
        expect(manifest.client["screens/service-screen"]?.imports?.length).toBeGreaterThan(20);
    });
});

describe("a page drawn from a bundle", () => {
    it("names the module and all its chunks to the browser before it hydrates", async () => {
        const { provideShared } = await import("@/lib/app-bundles/shared-server");
        const { swapBundle } = await import("@/lib/app-bundles/loader");
        const preloaded: string[] = [];
        provideShared({
            "polaris:mount": { AppBundleMount: "mount" },
            "polaris:preload": { preloadModule: (href: string) => preloaded.push(href) }
        });
        const entry = manifest.client["screens/service-screen"] as Entry;
        swapBundle({
            id: "hospitality",
            dir: root,
            version: "v1",
            manifest: { client: { "screens/service-screen": entry, "screens/legacy": { file: "client/legacy.js", exports: ["Legacy"] } } },
            server: { extension: {}, routes: {}, actions: {} }
        } as never);
        type Reference = (props: Record<string, unknown>) => { props: { src: string; name: string } };
        const reference = (globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-client-ref")] as (
            app: string,
            module: string,
            name: string
        ) => Reference;

        const drawn = reference("hospitality", "screens/service-screen", "ServiceScreen")({ manager: true });
        expect(drawn.props.src).toBe(`/api/app-bundles/hospitality/v1/${entry.file}`);
        expect(preloaded).toEqual([entry.file, ...(entry.imports ?? [])].map((file) => `/api/app-bundles/hospitality/v1/${file}`));

        // A bundle built before modules listed their chunks still draws, naming the module alone.
        preloaded.length = 0;
        reference("hospitality", "screens/legacy", "Legacy")({});
        expect(preloaded).toEqual(["/api/app-bundles/hospitality/v1/client/legacy.js"]);
    });
});
