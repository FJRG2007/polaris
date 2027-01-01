import * as url from "node:url";
import { test } from "node:test";
import * as path from "node:path";
import * as assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { triggers, readTriggers } from "../../../.github/scripts/workflow-triggers.mjs";

/**
 * polar-code-e2e.yml leaves out the parts of `@polaris/core` Polar Code never
 * reads, so a change to mail or to the firewall does not start real sessions.
 * This keeps the list honest: a core module Polar Code does read - by name,
 * through a namespace, or behind another module - is never left out.
 */

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..", "..");
const core = path.join(root, "dashboard", "packages", "core", "src");

const readers = [
    "dashboard/apps/web/src/lib/agents",
    "dashboard/apps/web/src/lib/polar",
    "dashboard/apps/web/src/components/polar",
    "dashboard/apps/web/src/app/(app)/polar",
    "dashboard/apps/web/src/app/api/agents",
    "dashboard/apps/web/src/app/api/polar",
    "dashboard/apps/web/src/app/api/v1/sessions",
    "dashboard/apps/web/test/e2e/polar-code",
    "dashboard/packages/agent-core",
    "dashboard/packages/agent-runtime",
    "dashboard/packages/cli",
    "dashboard/packages/hostd-client",
    "dashboard/packages/sdk",
    "dashboard/services/agent-session"
];

function sources(dir) {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name === "dist") return [];
        const at = path.join(dir, entry.name);
        if (entry.isDirectory()) return sources(at);
        return /\.(ts|tsx|mts|mjs)$/.test(entry.name) ? [at] : [];
    });
}

/** Every core module Polar Code reaches, as paths under `src`. */
function reached() {
    const modules = new Map(
        sources(core)
            .filter((file) => !file.endsWith(".test.ts"))
            .map((file) => [path.relative(core, file).split(path.sep).join("/"), readFileSync(file, "utf8")])
    );
    const declaredIn = new Map();
    const declaration = /^export (?:declare )?(?:abstract )?(?:async )?(?:const enum|function\*?|const|let|class|interface|type|enum) (\w+)/gm;
    for (const [name, text] of modules) {
        for (const [, symbol] of text.matchAll(declaration)) declaredIn.set(symbol, [...(declaredIn.get(symbol) ?? []), name]);
    }
    const found = new Set();
    const readSymbol = (symbol) => declaredIn.get(symbol)?.forEach((name) => found.add(name));
    for (const file of readers.flatMap((dir) => sources(path.join(root, dir)))) {
        const text = readFileSync(file, "utf8");
        if (!text.includes("@polaris/core")) continue;
        for (const [, names] of text.matchAll(/(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@polaris\/core[^"']*["']/g)) {
            for (const one of names.split(",")) readSymbol(one.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]);
        }
        for (const [, space] of text.matchAll(/import\s+(?:type\s+)?\*\s+as\s+(\w+)\s+from\s*["']@polaris\/core[^"']*["']/g)) {
            for (const [, symbol] of text.matchAll(new RegExp(`\\b${space}\\.(\\w+)`, "g"))) readSymbol(symbol);
        }
        for (const [, sub] of text.matchAll(/["']@polaris\/core\/([\w/-]+)["']/g)) {
            for (const name of [`${sub}.ts`, `${sub}/index.ts`]) if (modules.has(name)) found.add(name);
        }
    }
    // The barrel names every module, so following it would reach all of them.
    for (const name of found) {
        if (name === "index.ts") continue;
        for (const [, target] of modules.get(name).matchAll(/from\s+["'](\.[^"']+)["']/g)) {
            const at = path.posix.join(path.posix.dirname(name), target).replace(/\.js$/, "");
            for (const next of [`${at}.ts`, `${at}/index.ts`]) if (next !== "index.ts" && modules.has(next)) found.add(next);
        }
    }
    return [...found];
}

const filters = readTriggers(readFileSync(path.join(root, ".github", "workflows", "polar-code-e2e.yml"), "utf8")).filter(
    ({ event }) => event === "push" || event === "pull_request"
);

test("a core module Polar Code reads still starts its sessions", () => {
    const names = reached();
    assert.ok(names.length > 40, `only ${names.length} modules found: the reader above no longer understands the imports`);
    for (const { event, keys } of filters) {
        const missed = names.filter((name) => !triggers(keys.paths, `dashboard/packages/core/src/${name}`));
        assert.deepEqual(missed, [], `on.${event} leaves out core modules Polar Code reads`);
    }
});

test("core modules of other areas start no session", () => {
    for (const { event, keys } of filters) {
        for (const name of ["src/runner-policy.ts", "src/mailbox-spam.ts", "src/waf-rules.ts", "src/sheets/pivot-engine.ts", "test/runner-policy.test.ts"]) {
            assert.equal(triggers(keys.paths, `dashboard/packages/core/${name}`), false, `on.${event} starts for ${name}`);
        }
    }
});
